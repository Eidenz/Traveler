// client/src/pages/trips/EditTrip.jsx
import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { toLocalDate, toDateString, findItemsOutsideTrip } from '../../utils/dateUtils';
import { ArrowLeft, Calendar, MapPin, Upload, X, Image as ImageIcon } from 'lucide-react';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/Card';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import { tripAPI } from '../../services/api';
import toast from 'react-hot-toast';
import { getImageUrl } from '../../utils/imageUtils';
import { useTranslation } from 'react-i18next';

const EditTrip = () => {
  const { tripId } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    location: '',
    photo_album_url: '',
    start_date: new Date(),
    end_date: new Date(new Date().setDate(new Date().getDate() + 7)),
  });
  
  const [coverImage, setCoverImage] = useState(null);
  const [coverImagePreview, setCoverImagePreview] = useState(null);
  const [existingCoverImage, setExistingCoverImage] = useState(null);
  const [removeCover, setRemoveCover] = useState(false);
  const [tripItems, setTripItems] = useState({ activities: [], lodging: [], transportation: [] });
  const [loading, setLoading] = useState(false);
  const [fetchLoading, setFetchLoading] = useState(true);
  const [errors, setErrors] = useState({});
  
  // Fetch existing trip data
  useEffect(() => {
    const fetchTripData = async () => {
      try {
        setFetchLoading(true);
        const response = await tripAPI.getTripById(tripId);
        const trip = response.data.trip;
        // Kept to warn when new dates would leave some of them outside the trip
        setTripItems({
          activities: response.data.activities || [],
          lodging: response.data.lodging || [],
          transportation: response.data.transportation || [],
        });
        
        // Set form data from response
        setFormData({
          name: trip.name,
          description: trip.description || '',
          location: trip.location || '',
          photo_album_url: trip.photo_album_url || '',
          // Local calendar days — see utils/dateUtils.js for why not new Date(str)
          start_date: toLocalDate(trip.start_date) || new Date(),
          end_date: toLocalDate(trip.end_date) || new Date(),
        });
        
        // Set existing cover image
        if (trip.cover_image) {
          setExistingCoverImage(getImageUrl(trip.cover_image));
        }
      } catch (error) {
        console.error('Error fetching trip:', error);
        toast.error(t('errors.loadFailed', { item: t('trips.title').toLowerCase() }));
        navigate('/trips');
      } finally {
        setFetchLoading(false);
      }
    };

    fetchTripData();
  }, [tripId, navigate, t]);
  
  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
    
    // Clear error for this field when user types
    if (errors[name]) {
      setErrors(prev => ({ ...prev, [name]: '' }));
    }
  };
  
  const handleDateChange = (field, date) => {
    setFormData(prev => ({ ...prev, [field]: date }));
    
    // Clear error for this field when user selects a date
    if (errors[field]) {
      setErrors(prev => ({ ...prev, [field]: '' }));
    }
  };
  
  const handleImageChange = (e) => {
    const file = e.target.files[0];
    
    if (file) {
      setCoverImage(file);
      setExistingCoverImage(null);
      
      // Create a preview URL
      const reader = new FileReader();
      reader.onload = () => {
        setCoverImagePreview(reader.result);
      };
      reader.readAsDataURL(file);
      
      // Clear error for cover image
      if (errors.cover_image) {
        setErrors(prev => ({ ...prev, cover_image: '' }));
      }
    }
  };
  
  const handleRemoveImage = () => {
    setCoverImage(null);
    setCoverImagePreview(null);
    // Removing a cover that is already saved has to be told to the server
    if (existingCoverImage) setRemoveCover(true);
    setExistingCoverImage(null);
  };
  
  const validateForm = () => {
    const newErrors = {};
    
    if (!formData.name.trim()) {
      newErrors.name = t('errors.required', { field: t('trips.tripName') });
    }
    
    if (!formData.start_date) {
      newErrors.start_date = t('errors.required', { field: t('trips.startDate') });
    }
    
    if (!formData.end_date) {
      newErrors.end_date = t('errors.required', { field: t('trips.endDate') });
    }
    
    if (formData.start_date && formData.end_date && formData.start_date > formData.end_date) {
      newErrors.end_date = t('errors.dateAfter', {
        endField: t('trips.endDate'),
        startField: t('trips.startDate')
      });
    }

    if (formData.photo_album_url.trim()) {
      try {
        const parsed = new URL(formData.photo_album_url.trim());
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
      } catch {
        newErrors.photo_album_url = t('errors.invalidUrl', 'Must be a valid http(s) link');
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };
  
  const handleSubmit = async (e) => {
    e.preventDefault();
    
    if (validateForm()) {
      // Shortening or moving the trip can leave planned items outside it.
      // They are not deleted, but no day shows them any more — say so first.
      const outside = findItemsOutsideTrip({
        startDate: toDateString(formData.start_date),
        endDate: toDateString(formData.end_date),
        ...tripItems,
      });
      if (outside.count > 0 && !window.confirm(t('trips.outsideDatesConfirm', {
        count: outside.count,
        defaultValue_one: '{{count}} planned item falls outside these dates. It is kept, but will only appear in an "Outside the trip dates" list until you move it or change the dates back. Save anyway?',
        defaultValue_other: '{{count}} planned items fall outside these dates. They are kept, but will only appear in an "Outside the trip dates" list until you move them or change the dates back. Save anyway?',
      }))) {
        return;
      }

      try {
        setLoading(true);
        
        // Format dates for API
        const formattedData = {
          ...formData,
          start_date: toDateString(formData.start_date),
          end_date: toDateString(formData.end_date),
        };
        
        // Create FormData object for file upload
        const tripFormData = new FormData();
        
        // Append all text data
        Object.keys(formattedData).forEach(key => {
          tripFormData.append(key, formattedData[key]);
        });
        
        // Append cover image if exists
        if (coverImage) {
          tripFormData.append('cover_image', coverImage);
        } else if (removeCover) {
          tripFormData.append('remove_cover', 'true');
        }
        
        await tripAPI.updateTrip(tripId, tripFormData);
        
        toast.success(t('trips.updateSuccess'));
        navigate(`/trips/${tripId}`);
      } catch (error) {
        console.error('Error updating trip:', error);
        toast.error(error.response?.data?.message || t('errors.saveFailed', { item: t('trips.title').toLowerCase() }));
      } finally {
        setLoading(false);
      }
    }
  };
  
  if (fetchLoading) {
    return (
      <div className="max-w-3xl mx-auto">
        <div className="animate-pulse">
          <div className="h-4 w-24 bg-gray-300 dark:bg-gray-700 rounded mb-6"></div>
          <div className="h-10 w-full bg-gray-300 dark:bg-gray-700 rounded mb-6"></div>
          <div className="space-y-4">
            <div className="h-10 bg-gray-300 dark:bg-gray-700 rounded"></div>
            <div className="h-24 bg-gray-300 dark:bg-gray-700 rounded"></div>
            <div className="h-10 bg-gray-300 dark:bg-gray-700 rounded"></div>
            <div className="grid grid-cols-2 gap-4">
              <div className="h-10 bg-gray-300 dark:bg-gray-700 rounded"></div>
              <div className="h-10 bg-gray-300 dark:bg-gray-700 rounded"></div>
            </div>
            <div className="h-48 bg-gray-300 dark:bg-gray-700 rounded"></div>
          </div>
        </div>
      </div>
    );
  }
  
  return (
    <div className="max-w-3xl mx-auto">
      <div className="mb-6">
        <Link 
          to={`/trips/${tripId}`} 
          className="inline-flex items-center text-sm text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
        >
          <ArrowLeft className="mr-1 h-4 w-4" />
          {t('common.back', 'Back to trip')}
        </Link>
      </div>
      
      <Card>
        <CardHeader>
          <CardTitle>{t('trips.editTrip')}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="space-y-4">
              {/* Trip Name */}
              <Input
                label={t('trips.tripName')}
                id="name"
                name="name"
                value={formData.name}
                onChange={handleChange}
                placeholder={t('trips.tripNamePlaceholder', 'Summer in Tokyo')}
                error={errors.name}
                required
              />
              
              {/* Trip Description */}
              <div className="space-y-1">
                <label 
                  htmlFor="description" 
                  className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                >
                  {t('trips.description')}
                </label>
                <textarea
                  id="description"
                  name="description"
                  value={formData.description}
                  onChange={handleChange}
                  placeholder={t('trips.descriptionPlaceholder', 'A brief description of your trip')}
                  className="block w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white py-2 px-3 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  rows={3}
                />
              </div>
              
              {/* Trip Location */}
              <Input
                label={t('trips.location')}
                id="location"
                name="location"
                value={formData.location}
                onChange={handleChange}
                placeholder={t('trips.locationPlaceholder', 'Tokyo, Japan')}
                icon={<MapPin className="h-5 w-5 text-gray-400" />}
              />

              {/* Photo album link — shown as a chip in the trip header */}
              <div>
                <Input
                  label={t('trips.photoAlbum', 'Photo album link')}
                  id="photo_album_url"
                  name="photo_album_url"
                  type="url"
                  value={formData.photo_album_url}
                  onChange={handleChange}
                  placeholder="https://photos.app.goo.gl/…"
                  icon={<ImageIcon className="h-5 w-5 text-gray-400" />}
                  error={errors.photo_album_url}
                />
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  {t('trips.photoAlbumHint', 'Optional — a shared album (Google Photos, etc.) where everyone uploads their pictures. Appears in the trip header.')}
                </p>
              </div>
              
              {/* Trip Dates */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label 
                    htmlFor="start_date" 
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                  >
                    {t('trips.startDate')} <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Calendar className="h-5 w-5 text-gray-400" />
                    </div>
                    <DatePicker
                      selected={formData.start_date}
                      onChange={(date) => handleDateChange('start_date', date)}
                      selectsStart
                      startDate={formData.start_date}
                      endDate={formData.end_date}
                      dateFormat="MMMM d, yyyy"
                      className={`
                        block w-full rounded-md pl-10 py-2 pr-3 
                        text-gray-900 dark:text-white
                        border ${errors.start_date ? 'border-red-500' : 'border-gray-300 dark:border-gray-600'} 
                        bg-white dark:bg-gray-800
                        focus:outline-none focus:ring-2 
                        ${errors.start_date ? 'focus:ring-red-500' : 'focus:ring-blue-500'} 
                        focus:border-transparent
                      `}
                    />
                  </div>
                  {errors.start_date && (
                    <p className="mt-1 text-sm text-red-500 dark:text-red-400">
                      {errors.start_date}
                    </p>
                  )}
                </div>
                
                <div className="space-y-1">
                  <label 
                    htmlFor="end_date" 
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                  >
                    {t('trips.endDate')} <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Calendar className="h-5 w-5 text-gray-400" />
                    </div>
                    <DatePicker
                      selected={formData.end_date}
                      onChange={(date) => handleDateChange('end_date', date)}
                      selectsEnd
                      startDate={formData.start_date}
                      endDate={formData.end_date}
                      minDate={formData.start_date}
                      dateFormat="MMMM d, yyyy"
                      className={`
                        block w-full rounded-md pl-10 py-2 pr-3 
                        text-gray-900 dark:text-white
                        border ${errors.end_date ? 'border-red-500' : 'border-gray-300 dark:border-gray-600'} 
                        bg-white dark:bg-gray-800
                        focus:outline-none focus:ring-2 
                        ${errors.end_date ? 'focus:ring-red-500' : 'focus:ring-blue-500'} 
                        focus:border-transparent
                      `}
                    />
                  </div>
                  {errors.end_date && (
                    <p className="mt-1 text-sm text-red-500 dark:text-red-400">
                      {errors.end_date}
                    </p>
                  )}
                </div>
              </div>
              
              {/* Cover Image */}
              <div className="space-y-1">
                <label 
                  className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                >
                  {t('trips.coverImage')}
                </label>
                
                {coverImagePreview || existingCoverImage ? (
                  <div className="relative mt-2 rounded-lg overflow-hidden">
                    <img 
                      src={coverImagePreview || existingCoverImage} 
                      alt={t('trips.coverPreview', "Cover preview")} 
                      className="w-full h-48 object-cover"
                    />
                    <button
                      type="button"
                      onClick={handleRemoveImage}
                      className="absolute top-2 right-2 p-1 bg-gray-800/70 rounded-full text-white hover:bg-gray-700"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>
                ) : (
                  <div className="mt-2 flex justify-center px-6 pt-5 pb-6 border-2 border-gray-300 dark:border-gray-600 border-dashed rounded-lg">
                    <div className="space-y-1 text-center">
                      <Upload className="mx-auto h-12 w-12 text-gray-400" />
                      <div className="flex text-sm text-gray-600 dark:text-gray-400">
                        <label
                          htmlFor="cover_image"
                          className="relative cursor-pointer rounded-md font-medium text-blue-600 dark:text-blue-400 hover:text-blue-500 focus-within:outline-none focus-within:ring-2 focus-within:ring-offset-2 focus-within:ring-blue-500"
                        >
                          <span>{t('trips.uploadCover')}</span>
                          <input
                            id="cover_image"
                            name="cover_image"
                            type="file"
                            className="sr-only"
                            accept="image/*"
                            onChange={handleImageChange}
                          />
                        </label>
                        <p className="pl-1">{t('trips.dragDrop')}</p>
                      </div>
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        {t('common.imageTypes', "PNG, JPG, GIF up to 10MB")}
                      </p>
                    </div>
                  </div>
                )}
                
                {errors.cover_image && (
                  <p className="mt-1 text-sm text-red-500 dark:text-red-400">
                    {errors.cover_image}
                  </p>
                )}
              </div>
            </div>
            
            <div className="flex justify-end space-x-3">
              <Button
                type="button"
                variant="secondary"
                onClick={() => navigate(`/trips/${tripId}`)}
                disabled={loading}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={loading}
              >
                {t('common.save', 'Save Changes')}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
};

export default EditTrip;